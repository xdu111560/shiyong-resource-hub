/* 资源详情：字段展示、外链安全属性与来源说明。 */
(function () {
  'use strict';
  const { api, el, formatDate, formatBytes, toast } = window.SY;
  const root = document.getElementById('detail-root');
  const crumbList = document.getElementById('crumb-list');
  const crumbCurrent = document.getElementById('crumb-current');

  function resourceId() {
    const parts = window.location.pathname.split('/').filter(Boolean);
    return parts[parts.length - 1] || '';
  }

  function kv(label, value, extraClass) {
    return el('div', { class: 'kv' }, [
      el('span', { class: 'k', text: label }),
      el('span', { class: extraClass ? `v ${extraClass}` : 'v', text: value }),
    ]);
  }

  function fail(message, detail) {
    root.textContent = '';
    const box = el('div', { class: 'empty' }, [
      el('span', { class: 'eyebrow', text: '无法显示' }),
      el('p', { class: 'big', text: message || '暂时无法显示此条目' }),
      el('p', { text: detail || '条目可能已下架，或链接地址有误' }),
    ]);
    box.appendChild(
      el('div', { class: 'cta-row' }, [
        el('a', { class: 'btn sm', href: '/websites' }, [
          el('span', { text: '返回列表' }),
          el('span', { class: 'knob' }, [el('span', { class: 'dot' })]),
        ]),
      ])
    );
    root.appendChild(box);
  }

  function externalLink(href, label, cls) {
    if (!/^https?:\/\//i.test(href || '')) return null;
    return el('a', { class: cls || 'btn-solid', href, target: '_blank', rel: 'noopener noreferrer' }, [
      el('span', { text: label }),
      el('span', { class: 'knob' }, [el('span', { class: 'dot' })]),
    ]);
  }

  function sideCard(resource) {
    const side = el('aside', { class: 'side-card', 'aria-label': '条目信息' });
    side.appendChild(kv('类型', resource.type === 'website' ? '网站' : '软件'));
    if (resource.category) side.appendChild(kv('分类', resource.category.name));
    if (resource.platform) side.appendChild(kv('平台', window.SY.library.platformText(resource)));
    if (resource.version) {
      side.appendChild(kv('版本', resource.version));
      if (resource.versionSource) side.appendChild(kv('版本来源', resource.versionSource, 'small'));
    }
    side.appendChild(kv('收录时间', formatDate(resource.createdAt)));
    side.appendChild(kv('最近更新', formatDate(resource.updatedAt)));

    if (resource.tutorial && resource.tutorial.url) {
      const isDemo = (resource.tutorial.kind || 'tutorial') === 'demo';
      const tutorial = externalLink(resource.tutorial.url, isDemo ? '看演示视频' : '看 B 站教程', 'btn-line');
      if (tutorial) {
        const box = el('div', { class: 'tutorial-card' }, [
          el('div', { class: 'tutorial-head' }, [
            el('span', { class: 'eyebrow', text: '视频资料' }),
            el('span', { class: `badge tutorial-kind${isDemo ? ' demo' : ''}`, text: isDemo ? '演示 / 介绍' : '操作教程' }),
          ]),
          el('p', { class: 'tutorial-title', text: resource.tutorial.title || 'B 站视频' }),
        ]);
        if (resource.tutorial.author) {
          box.appendChild(el('p', { class: 'small muted', text: `UP 主：${resource.tutorial.author}` }));
        }
        if (resource.tutorial.likes !== null && resource.tutorial.likes !== undefined) {
          const checked = resource.tutorial.checkedAt ? ` · 核查于 ${resource.tutorial.checkedAt}` : '';
          box.appendChild(el('p', { class: 'small muted', text: `点赞 ${resource.tutorial.likes.toLocaleString('zh-CN')}${checked}` }));
        } else if (resource.tutorial.checkedAt) {
          box.appendChild(el('p', { class: 'small muted', text: `核查于 ${resource.tutorial.checkedAt}` }));
        }
        box.appendChild(el('div', { class: 'cta-row' }, [tutorial]));
        side.appendChild(box);
      }
    }

    if (resource.type === 'website') {
      const source = resource.url || resource.officialUrl || '';
      const safe = /^https?:\/\//i.test(source) ? source : null;
      const actions = el('div', { class: 'cta-row' });
      if (safe) {
        actions.appendChild(
          el('a', { class: 'btn-solid', href: safe, target: '_blank', rel: 'noopener noreferrer' }, [
            el('span', { text: '访问网站' }),
            el('span', { class: 'knob' }, [el('span', { class: 'dot' })]),
          ])
        );
        side.appendChild(actions);
        side.appendChild(kv('地址', safe, 'mono'));
        side.appendChild(el('p', { class: 'notice small', text: '即将前往第三方网站，请留意其内容与隐私说明' }));
      } else if (!source) {
        side.appendChild(el('p', { class: 'notice warn small', text: '官方链接待补充' }));
      } else {
        side.appendChild(el('p', { class: 'notice warn small', text: '该条目的链接协议不被允许，已隐藏跳转。' }));
      }
    }

    if (resource.type === 'software') {
      const official = /^https?:\/\//i.test(resource.officialUrl || '') ? resource.officialUrl : '';
      const panel = el('div', { class: 'download-panel' }, [
        el('div', { class: 'dl-title', text: '官方页面' }),
        el('p', {
          class: 'small muted',
          text: '安装与更新请通过软件官网或官方仓库完成｜本站不托管安装包，只提供介绍和跳转入口',
        }),
      ]);
      if (official) {
        panel.appendChild(
          el('div', { class: 'dl-file' }, [
            window.SY.iconImage(resource, '', 26),
            el('span', { class: 'mono', text: official.replace(/^https?:\/\//, '').replace(/\/$/, '') }),
          ])
        );
        panel.appendChild(
          el('div', { class: 'cta-row' }, [
            el('a', { class: 'btn-solid', href: official, target: '_blank', rel: 'noopener noreferrer' }, [
              el('span', { text: '访问官网' }),
              el('span', { class: 'knob' }, [el('span', { class: 'dot' })]),
            ]),
          ])
        );
      } else {
        panel.appendChild(el('p', { class: 'notice warn small', text: '官方链接待补充' }));
      }
      side.appendChild(panel);
      if (official) {
        side.appendChild(el('p', { class: 'notice small', text: '即将前往第三方网站，请留意其内容与隐私说明' }));
      }
      side.appendChild(
        el('p', {
          class: 'notice small',
          text: '下载前确认地址与发布者，按官方说明核对文件',
        })
      );
    }
    // A5：分享资源（Uiverse hard-starfish-64）挂载点，脚本自动增强为分享按钮
    side.appendChild(
      el('div', { class: 'sy-share-slot', dataset: { syShare: 'resource', syTitle: resource.name } })
    );
    return side;
  }

  async function render(resource) {
    const isWebsite = resource.type === 'website';
    const listHref = isWebsite ? '/websites' : '/software';
    crumbList.href = listHref;
    crumbList.textContent = isWebsite ? '网站' : '软件';
    crumbCurrent.textContent = resource.name;
    document.getElementById(isWebsite ? 'nav-websites' : 'nav-software').setAttribute('aria-current', 'page');

    root.textContent = '';
    const main = el('div', { class: 'detail-main' });
    const icon = window.SY.iconImage(resource, 'detail-icon-img', 48);
    main.appendChild(
      el('div', { class: 'detail-hero' }, [
        el('span', { class: 'detail-icon' }, [icon]),
        el('div', { class: 'detail-head' }, [
          el('span', { class: isWebsite ? 'badge' : 'badge platform', text: isWebsite ? '网站' : resource.platformLinks?.length > 1 ? '多平台软件' : window.SY.library.platformText(resource)+' 软件' }),
        ]),
      ])
    );
    main.appendChild(el('h1', { text: resource.name }));
    main.appendChild(el('p', { class: 'summary', text: resource.summary || '详细介绍正在补充，可先查看用途与来源' }));
    main.appendChild(window.SY.library.mount(resource));
    if (resource.tags && resource.tags.length) {
      const tags = el('div', { class: 'tags' }, resource.tags.map((tag) => el('span', { class: 'tag-pill', text: tag })));
      main.appendChild(tags);
    }
    const facts = el('section', { class: 'detail-facts', 'aria-label': '适用人群、推荐理由与费用核验' });
    if (resource.audience && resource.audience.length) {
      facts.appendChild(el('h2', { text: '适合谁' }));
      facts.appendChild(
        el('div', { class: 'fact-chips' }, resource.audience.map((who) => el('span', { class: 'fact-chip', text: who })))
      );
    }
    if (resource.recommendation) {
      facts.appendChild(el('h2', { text: '推荐理由' }));
      facts.appendChild(el('p', { class: 'fact-editorial', text: resource.recommendation }));
      facts.appendChild(el('p', { class: 'fact-note', text: '以上为本站编辑判断，事实与费用以下方核验信息为准。' }));
    }
    const pricing = resource.pricing || { type: 'unknown', note: '' };
    const pricingLabels = { free: '免费', freemium: '基础免费（含付费项）', paid: '付费', unknown: '费用待核验' };
    const stateLabels = { verified: '已核验', partial: '部分核验', pending: '待核验' };
    const state = resource.verificationState || 'pending';
    facts.appendChild(el('h2', { text: '费用与核验' }));
    facts.appendChild(
      el('p', { class: 'fact-line' }, [
        el('strong', { text: pricingLabels[pricing.type] || pricingLabels.unknown }),
        pricing.note ? el('span', { text: ` · ${pricing.note}` }) : null,
      ])
    );
    if (resource.limitations) {
      facts.appendChild(
        el('p', { class: 'fact-line' }, [el('strong', { text: '主要限制：' }), el('span', { text: resource.limitations })])
      );
    }
    facts.appendChild(
      el('p', { class: `fact-verify is-${state}` }, [
        el('strong', { text: stateLabels[state] || stateLabels.pending }),
        resource.verifiedAt ? el('span', { text: ` · ${resource.verifiedAt} 核对` }) : null,
      ])
    );
    if (resource.sources && resource.sources.length) {
      const sourceLine = el('p', { class: 'fact-sources' }, [el('span', { text: '第一方来源：' })]);
      resource.sources.forEach((source, index) => {
        sourceLine.appendChild(
          el('a', { href: source.url, target: '_blank', rel: 'noopener noreferrer', text: source.label || `来源 ${index + 1}` })
        );
      });
      facts.appendChild(sourceLine);
    }
    if (facts.childElementCount) main.appendChild(facts);
    main.appendChild(
      el('div', {
        class: 'detail-body',
        text: resource.description && resource.description.trim() ? resource.description : '详细介绍正在补充，可先查看用途与来源',
      })
    );
    const grid = el('div', { class: 'detail-grid' }, [main, sideCard(resource)]);
    root.appendChild(grid);
    const site = await window.SY.settings();
    document.body.setAttribute('data-title-locked', '');
    const siteName = (site && site.siteName) || '拾用';
    document.title = `${resource.name} · ${siteName}`;
    const meta = document.querySelector('meta[name="description"]');
    if (meta) meta.setAttribute('content', resource.summary || `${resource.name} · ${siteName}`);
  }

  async function init() {
    const id = resourceId();
    if (!id) {
      fail();
      return;
    }
    try {
      const data = await api(`/api/resources/${encodeURIComponent(id)}`);
      render(data.resource);
    } catch (error) {
      fail();
    }
  }

  init();
})();
