/* 首页：读取最新收录条目；右侧索引面板同样直接读取 /api/resources。
   资源库为空或读取失败时给出可操作的完整状态，不填充示意数据。 */
(function () {
  'use strict';
  const { api, el, resourceCard, iconImage } = window.SY;

  function emptyState() {
    return el('div', { class: 'empty empty-wide' }, [
      el('span', { class: 'eyebrow', text: '空库状态' }),
      el('p', { class: 'big', text: '还没有公开资源' }),
      el('p', {
        text: '新条目经核对后会出现在这里',
      }),
      el('div', { class: 'cta-row' }, [
        el('a', { class: 'btn sm', href: '/about' }, [
          el('span', { text: '了解收录标准' }),
          el('span', { class: 'knob' }, [el('span', { class: 'dot' })]),
        ]),
        el('a', { class: 'btn ghost sm', href: '/websites' }, [
          el('span', { text: '浏览网站' }),
          el('span', { class: 'knob' }, [el('span', { class: 'dot' })]),
        ]),
      ]),
    ]);
  }

  async function loadLatest() {
    const host = document.getElementById('latest-list');
    if (!host) return;
    host.setAttribute('aria-busy', 'true');
    try {
      const data = await api('/api/resources?type=website&pageSize=3&sort=updated');
      host.textContent = '';
      host.setAttribute('aria-busy', 'false');
      if (!data.items.length) {
        host.appendChild(emptyState());
        return;
      }
      for (const item of data.items) host.appendChild(resourceCard(item));
      if (window.SYEffect) window.SYEffect.refresh(host);
    } catch {
      host.textContent = '';
      host.setAttribute('aria-busy', 'false');
      const retry = el('button', { class: 'btn ghost sm', type: 'button' }, [
        el('span', { text: '重试' }),
      ]);
      retry.addEventListener('click', loadLatest);
      host.appendChild(
        el('div', { class: 'empty empty-wide' }, [
          el('p', { class: 'big', text: '资源暂时未能载入' }),
          el('p', { text: '稍后再试' }),
          el('div', { class: 'cta-row' }, [retry]),
        ])
      );
    }
  }

  function officialHost(item) {
    const raw = (item.officialUrl || item.url || '').trim();
    if (!raw) return '';
    try {
      return new URL(raw).hostname.replace(/^www\./, '');
    } catch {
      return '';
    }
  }

  function sceneRow(item, index) {
    const chips = [];
    if (item.category && item.category.name) {
      chips.push(el('span', { class: 'scene-chip', text: item.category.name }));
    }
    if (item.platform) {
      chips.push(
        el('span', {
          class: 'scene-chip',
          text: item.platform === 'android' ? 'Android' : 'Windows',
        })
      );
    }
    if (item.version) {
      chips.push(el('span', { class: 'scene-chip', text: 'v' + item.version }));
    }
    const host = officialHost(item);
    const meta = el('span', { class: 'scene-meta' }, [
      ...chips,
      host ? el('span', { class: 'scene-domain', text: host }) : null,
    ]);

    const body = el('span', { class: 'scene-body' }, [
      el('span', { class: 'scene-title', text: item.name || '未命名条目' }),
      el('span', { class: 'scene-sum', text: item.summary || '暂无简介' }),
      meta,
    ]);

    const labelParts = [item.name || '未命名条目'];
    if (item.category && item.category.name) labelParts.push(item.category.name);
    if (item.platform) labelParts.push(item.platform === 'android' ? 'Android' : 'Windows');
    if (item.version) labelParts.push('版本 ' + item.version);
    labelParts.push('查看详情');

    const row = el(
      'a',
      {
        class: 'scene-row',
        href: '/resources/' + item.id,
        draggable: 'false',
        'data-res-id': String(item.id),
        'aria-label': labelParts.join('，'),
      },
      [
        el('span', { class: 'scene-no', text: String(index + 1).padStart(2, '0') }),
        el('span', { class: 'scene-icon' }, [iconImage(item, 'scene-icon-img', 40)]),
        body,
        el('span', { class: 'scene-arrow', 'aria-hidden': 'true', text: '→' }),
      ]
    );
    return row;
  }

  function sceneEmptyState() {
    return el('div', { class: 'scene-empty' }, [
      el('span', { class: 'scene-empty-k', text: 'EMPTY / 尚无条目' }),
      el('h4', { text: '还没有公开资源' }),
      el('p', {
        text: '新条目经核对后会出现在这里',
      }),
      el('div', { class: 'scene-empty-links' }, [
        el('a', { href: '/about#standards' }, [el('span', { text: '阅读收录标准' })]),
        el('a', { href: '/submit' }, [el('span', { text: '推荐资源' })]),
      ]),
    ]);
  }

  function sceneErrorState(message, retry) {
    const box = el('div', { class: 'scene-error' }, [
      el('span', { class: 'scene-empty-k', text: 'OFFLINE / 读取失败' }),
      el('h4', { text: '资源暂时未能载入' }),
      el('p', { text: message || '稍后再试' }),
      el('div', { class: 'scene-empty-links' }, [
        el('button', { class: 'scene-retry', type: 'button', text: '重试' }),
        el('a', { href: '/websites' }, [el('span', { text: '浏览网站' })]),
      ]),
    ]);
    box.querySelector('.scene-retry').addEventListener('click', retry);
    return box;
  }

  async function loadScene() {
    const host = document.getElementById('scene-list');
    const counter = document.getElementById('scene-count');
    if (!host) return;
    host.setAttribute('aria-busy', 'true');
    try {
      const data = await api('/api/resources?pageSize=3&sort=updated');
      host.textContent = '';
      host.setAttribute('aria-busy', 'false');
      counter.textContent = data.total
        ? data.items.length + ' / ' + data.total + ' 条'
        : data.items.length + ' 条';
      if (!data.items.length) {
        host.appendChild(sceneEmptyState());
        return;
      }
      data.items.forEach((item, index) => host.appendChild(sceneRow(item, index)));
      if (window.SYEffect) window.SYEffect.refresh(host);
    } catch {
      host.textContent = '';
      host.setAttribute('aria-busy', 'false');
      counter.textContent = '读取失败';
      host.appendChild(
        sceneErrorState('稍后再试', loadScene)
      );
    }
  }

  loadLatest();
  loadScene();
})();
