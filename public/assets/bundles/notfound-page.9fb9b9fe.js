/* detail.js */
/* 资源详情：字段展示、外链安全属性与来源说明。 */
(function () {
  'use strict';
  const { api, el, formatDate, formatBytes, toast } = window.SY;
  const resource404 = document.body.dataset.page === 'notfound' && /^\/resources\/[1-9][0-9]*\/?$/.test(location.pathname);
  const root = document.getElementById('detail-root') || (resource404 ? document.querySelector('main .wrap') : null);
  if (!root) return;
  const crumbList = document.getElementById('crumb-list');
  const crumbCurrent = document.getElementById('crumb-current');
  let requestSequence = 0;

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

  // B3-R4：只接受本站目录页作为返回目标，参数白名单化，绝不接受外部 returnUrl。
  const LIST_PARAMS = ['q', 'category', 'sort', 'platform', 'page', 'topic', 'type'];

  function sanitizeListHref(candidate) {
    if (!candidate) return null;
    let url;
    try {
      url = new URL(candidate, window.location.origin);
    } catch {
      return null;
    }
    if (url.origin !== window.location.origin) return null;
    if (url.pathname !== '/' && url.pathname !== '/websites' && url.pathname !== '/software') return null;
    const params = new URLSearchParams();
    for (const [key, value] of url.searchParams) {
      if (LIST_PARAMS.includes(key) && value.length <= 80) params.append(key, value);
    }
    const query = params.toString();
    return url.pathname + (query ? '?' + query : '');
  }

  function backHref() {
    try {
      const saved = JSON.parse(sessionStorage.getItem('sy:resourceReturn') || 'null');
      if (saved && saved.id === resourceId()) return sanitizeListHref(saved.href) || (saved.type === 'software' ? '/software' : '/websites');
    } catch { /* Public navigation works without storage. */ }
    const fromReferrer = document.referrer ? sanitizeListHref(document.referrer) : null;
    if (fromReferrer) return fromReferrer;
    try {
      const stored = sanitizeListHref(window.sessionStorage.getItem('sy:lastList') || '');
      if (stored) return stored;
    } catch {
      /* 隐私模式下忽略 */
    }
    return null;
  }

  function retryButton() {
    const retry = el('button', { class: 'btn sm', type: 'button' }, [
      el('span', { text: '重试' }),
      el('span', { class: 'knob' }, [el('span', { class: 'dot' })]),
    ]);
    retry.addEventListener('click', () => init());
    return retry;
  }

  function fail(options) {
    const opts = options || {};
    const kind = opts.kind || 'notfound';
    const copy = {
      network: {
        eyebrow: '网络问题',
        big: '暂时无法连接',
        detail: '未能载入资源信息，请检查网络后重试。',
        retry: true,
      },
      server: {
        eyebrow: '服务暂不可用',
        big: '服务器暂时无法响应',
        detail: '可以稍后重试，或先回目录继续浏览。',
        retry: true,
      },
      notfound: {
        eyebrow: '条目不可用',
        big: '这个条目不存在或已下架',
        detail: '链接可能写错了，或条目已被移除。回目录可以继续按原条件筛选。',
        retry: false,
      },
    }[kind];
    const back = backHref();
    if (back && crumbList) {
      crumbList.href = back;
      crumbList.textContent = back.startsWith('/software') ? '软件' : '网站';
    }
    if (crumbCurrent) crumbCurrent.textContent = '资源暂不可用';
    window.SY.detailUnavailable = true;
    const comments = document.getElementById('comments');
    if (comments) comments.hidden = true;
    root.textContent = '';
    root.removeAttribute('aria-busy');
    const box = el('div', { class: 'empty' }, [
      el('span', { class: 'eyebrow', text: copy.eyebrow }),
      el('h1', { class: 'big', text: copy.big }),
      el('p', { text: copy.detail }),
    ]);
    const actions = el('div', { class: 'cta-row' });
    if (back) {
      const label = back.indexOf('/software') === 0 ? '返回软件目录' : '返回网站目录';
      actions.appendChild(
        el('a', { class: 'btn sm', href: back }, [
          el('span', { text: label }),
          el('span', { class: 'knob' }, [el('span', { class: 'dot' })]),
        ])
      );
    } else {
      for (const [href, label] of [['/websites', '返回网站目录'], ['/software', '返回软件目录']]) {
        actions.appendChild(
          el('a', { class: 'btn sm', href }, [
            el('span', { text: label }),
            el('span', { class: 'knob' }, [el('span', { class: 'dot' })]),
          ])
        );
      }
    }
    if (copy.retry) actions.appendChild(retryButton());
    box.appendChild(actions);
    root.appendChild(box);
    document.body.setAttribute('data-title-locked', '');
    document.title = `${copy.big} · 拾用`;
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
        // The primary visit action is already displayed after the summary.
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
      const platformEntries = window.SY.library.links(resource);
      const hasEntries = platformEntries.length > 0;
      // B3-R1：侧栏只放通用项目主页，避免和上方「平台入口」主按钮争同一下载语义。
      const panel = el('div', { class: 'download-panel' }, [
        el('div', { class: 'dl-title', text: hasEntries ? '项目主页' : '官方页面' }),
        el('p', {
          class: 'small muted',
          text: hasEntries
            ? '通用项目页：介绍、文档与多平台入口汇总，不等同于某个平台的安装包'
            : '安装与更新请通过软件官网或官方仓库完成｜本站不托管安装包，只提供介绍和跳转入口',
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
            el('a', { class: 'btn-line', href: official, 'data-official-id':resource.id, target: '_blank', rel: 'noopener noreferrer' }, [
              el('span', { text: hasEntries ? '访问项目主页' : '访问官网' }),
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
    side.appendChild(kv('收录时间', formatDate(resource.createdAt)));
    side.appendChild(kv('最近更新', formatDate(resource.updatedAt)));
    side.appendChild(
      el('div', { class: 'sy-share-slot', dataset: { syShare: 'resource', syTitle: resource.name } })
    );
    return side;
  }

  async function render(resource) {
    window.SY.detailUnavailable = false;
    const comments = document.getElementById('comments');
    if (comments) comments.hidden = false;
    const isWebsite = resource.type === 'website';
    const listHref = isWebsite ? '/websites' : '/software';
    crumbList.href = listHref;
    crumbList.textContent = isWebsite ? '网站' : '软件';
    crumbCurrent.textContent = resource.name;
    document.getElementById(isWebsite ? 'nav-websites' : 'nav-software').setAttribute('aria-current', 'page');

    root.textContent = '';
    const main = el('div', { class: 'detail-main' });
    const icon = window.SY.iconImage(resource, 'detail-icon-img', 52);
    const headerCard = el('section', { class: 'detail-header-card', 'aria-label': '工具概览' });
    headerCard.appendChild(
      el('div', { class: 'detail-hero' }, [
        el('span', { class: 'detail-icon' }, [icon]),
        el('div', { class: 'detail-head' }, [
          el('span', { class: isWebsite ? 'badge' : 'badge platform', text: isWebsite ? '网站' : resource.platformLinks?.length > 1 ? '多平台软件' : window.SY.library.platformText(resource)+' 软件' }),
          el('h1', { text: resource.name }),
        ]),
      ])
    );
    headerCard.appendChild(el('p', { class: 'summary', text: resource.summary || '详细介绍正在补充，可先查看用途与来源' }));
    headerCard.appendChild(window.SY.library.mount(resource));

    // R3.2: Detail page "找替代品" entry alongside existing "问问拾用 AI"
    const altBtn = el('button', {
      type: 'button',
      class: 'btn-line sm detail-alt-btn',
      id: 'btn-find-alternatives',
      'aria-expanded': 'false',
      'aria-controls': 'alternatives-panel',
      text: '⇄ 找替代品',
    });
    const aiRow = el('div', { class: 'detail-ai-row' }, [
      el('a', { class: 'ai-ask', href: '/ai?resource=' + resource.id, text: '✦ 问问拾用 AI' }),
      altBtn,
    ]);
    const altPanel = el('section', { class: 'alt-panel', id: 'alternatives-panel', 'aria-label': '站内替代工具对比', hidden: true });
    let altLoaded = false;
    let altSeq = 0;

    async function loadAlternatives(platformVal, freeVal) {
      const mySeq = ++altSeq;
      const body = altPanel.querySelector('.alt-results');
      if (body) {
        body.textContent = '';
        body.append(el('p', { class: 'alt-note', text: '正在从已核验目录中筛选替代方案…' }));
      }
      try {
        const qs = new URLSearchParams();
        if (platformVal) qs.set('platform', platformVal);
        if (freeVal) qs.set('freeOnly', '1');
        const data = await api(`/api/resources/${resource.id}/alternatives` + (qs.toString() ? '?' + qs.toString() : ''));
        if (mySeq !== altSeq || !body) return;
        body.textContent = '';
        if (data.shortfallNote) {
          body.append(el('p', { class: 'alt-shortfall', text: data.shortfallNote }));
        }
        if (!data.items || !data.items.length) return;
        const grid = el('div', { class: 'alt-grid' });
        for (const cand of data.items) {
          const officialNode = /^https?:\/\//i.test(cand.officialUrl || '')
            ? el('a', { class: 'btn-line sm', href: cand.officialUrl, 'data-official-id':cand.id, target: '_blank', rel: 'noopener noreferrer', text: '官方入口 ↗' })
            : null;
          grid.append(
            el('article', { class: 'alt-card' }, [
              el('div', { class: 'alt-card-head' }, [
                window.SY.iconImage(cand, 'alt-card-icon', 32),
                el('div', { class: 'alt-card-title-wrap' }, [
                  el('a', { class: 'alt-card-name', href: '/resources/' + cand.id, text: cand.name }),
                  el('span', { class: 'alt-card-cat', text: cand.category ? cand.category.name : (cand.type === 'website' ? '网站' : '软件') }),
                ]),
              ]),
              el('dl', { class: 'alt-diff-list' }, [
                el('dt', { text: '适用场景' }), el('dd', { text: cand.comparison.fitFor }),
                el('dt', { text: '平台支持' }), el('dd', { text: cand.comparison.platformDiff }),
                el('dt', { text: '费用对比' }), el('dd', { text: cand.comparison.pricingDiff }),
                el('dt', { text: '主要差异' }), el('dd', { text: cand.comparison.keyDiff }),
              ]),
              el('div', { class: 'alt-card-actions' }, [
                el('a', { class: 'btn-solid sm', href: '/resources/' + cand.id, text: '查看详情' }),
                officialNode,
              ]),
            ])
          );
        }
        body.append(grid);
        const askAi = el('button', { type: 'button', class: 'btn-line sm alt-ask-ai', text: '让拾用 AI 深入对比这几款' });
        askAi.addEventListener('click', () => {
          const names = data.items.map((x) => x.name).join('、');
          const qText = `请对比 ${resource.name} 与 ${names}，说明各自适用场景、平台、费用和主要差异。`;
          try { sessionStorage.setItem('sy-lab-question', JSON.stringify({ question: qText, id: resource.id })); } catch {}
          location.assign('/ai?resource=' + resource.id);
        });
        body.append(askAi);
      } catch {
        if (mySeq === altSeq && body) {
          body.textContent = '';
          body.append(el('p', { class: 'alt-note', text: '替代方案暂时无法读取，请稍后重试。' }));
        }
      }
    }

    altBtn.addEventListener('click', () => {
      const opening = altPanel.hidden;
      altPanel.hidden = !opening;
      altBtn.setAttribute('aria-expanded', String(opening));
      if (opening && !altLoaded) {
        altLoaded = true;
        const osSel = el('select', { class: 'alt-select', 'aria-label': '按平台筛选替代品' }, [
          el('option', { value: '', text: '不限平台' }),
          el('option', { value: 'windows', text: 'Windows' }),
          el('option', { value: 'macos', text: 'macOS' }),
          el('option', { value: 'linux', text: 'Linux' }),
          el('option', { value: 'android', text: 'Android' }),
          el('option', { value: 'ios', text: 'iOS' }),
        ]);
        const freeChk = el('input', { type: 'checkbox', id: 'alt-free-only' });
        const reload = () => loadAlternatives(osSel.value, freeChk.checked);
        osSel.addEventListener('change', reload);
        freeChk.addEventListener('change', reload);
        altPanel.append(
          el('div', { class: 'alt-head' }, [
            el('strong', { text: `与 ${resource.name} 可替代的站内已核验工具` }),
            el('div', { class: 'alt-filters' }, [
              osSel,
              el('label', { class: 'alt-free-label', for: 'alt-free-only' }, [freeChk, el('span', { text: '仅看免费' })]),
            ]),
          ]),
          el('div', { class: 'alt-results', 'aria-live': 'polite' })
        );
        reload();
      }
    });

    headerCard.appendChild(aiRow);
    headerCard.appendChild(altPanel);
    if (resource.tags && resource.tags.length) {
      const tags = el('div', { class: 'tags' }, resource.tags.map((tag) => el('span', { class: 'tag-pill', text: tag })));
      headerCard.appendChild(tags);
    }
    if (window.SY.applyBrandTint) window.SY.applyBrandTint(headerCard, icon);
    main.appendChild(headerCard);

    const facts = el('section', { class: 'detail-facts', id: 'sec-facts', 'aria-label': '适用人群、推荐理由与费用核验' });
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
    if (resource.catalog) {
      const f=resource.catalog;
      const names=[f.sub,f.open&&'开源',f.guest&&'免注册',f.zh&&'支持中文'].filter(Boolean);
      facts.appendChild(el('div',{class:'catalog-facts'},names.map(text=>el('span',{text}))));
    }
    if (facts.childElementCount) main.appendChild(facts);

    const bodyText = resource.description && resource.description.trim() ? resource.description.trim() : '';
    const bodyEl = el('section', { class: 'detail-body', id: 'sec-body', 'aria-label': '详细介绍' }, [
      el('h2', { class: 'detail-subhead', text: '详细介绍' }),
      el('p', { class: 'detail-body-text', text: bodyText || '详细介绍正在补充，可先查看用途与来源' }),
    ]);
    main.appendChild(bodyEl);
    const factsExtra=resource.catalog;
    if (factsExtra?.image) {
      const label = resource.name + ' 使用截图';
      const imagePath='/assets/previews/'+factsExtra.image+'.webp';
      const preview=el('a',{class:'catalog-shot',href:imagePath,target:'_blank',rel:'noopener noreferrer','aria-label':label+'，新标签页查看大图'},[
        el('img',{src:imagePath,alt:label,loading:'lazy',decoding:'async'}),
        el('span',{text:'查看大图 ↗'})
      ]);
      main.appendChild(el('section',{id:'sec-screen',class:'catalog-preview'},[
        el('h2',{class:'detail-subhead',text:'使用截图'}),preview,
        el('a',{href:factsExtra.source,target:'_blank',rel:'noopener noreferrer',text:factsExtra.caption+' ↗'})
      ]));
    }


    const grid = el('div', { class: 'detail-grid' }, [main, sideCard(resource)]);
    root.appendChild(grid);

    // R11: Section navigation only when content is substantial, never empty tabs.
    const tocItems = [];
    if (facts.childElementCount) tocItems.push({ href: '#sec-facts', label: '费用与核验' });
    if (factsExtra?.image) tocItems.push({href:'#sec-screen',label:'使用截图'});
    if (bodyText.length >= 60) tocItems.push({ href: '#sec-body', label: '详细介绍' });
    if (comments && !comments.hidden) tocItems.push({ href: '#comments', label: '用户留言' });
    let tocNav = null;
    const isLongPage = bodyText.length >= 220 || main.scrollHeight > 780;
    if (isLongPage && tocItems.length >= 2) {
      tocNav = el(
        'nav',
        { class: 'detail-toc', 'aria-label': '页面分区导航' },
        tocItems.map((it) => el('a', { href: it.href, text: it.label }))
      );
      headerCard.after(tocNav);
    }

    // Tab-local, capped history. No tokens, outbound URLs or user profiles.
    try {
      const seen=JSON.parse(sessionStorage.getItem('sy:recent')||'[]');
      sessionStorage.setItem('sy:recent',JSON.stringify([{id:resource.id,name:resource.name},...seen.filter(x=>x.id!==resource.id)].slice(0,12)));
    } catch {}
    {
      api('/api/resources/'+resource.id+'/similar').then(({items:matches})=>{
        if (!matches.length || !grid.isConnected) return;
        const related=el('section',{class:'related-tools',id:'sec-related'},[el('h2',{text:'同类工具'}),el('div',{class:'grid-res'},matches.map(item=>el('div',{class:'catalog-match'},[el('small',{text:'同样适合 · '+item.reason}),window.SY.resourceCard(item)])))]);
        grid.after(related);
        if (window.SYEffect) window.SYEffect.refresh(related);
        if (tocNav && tocNav.isConnected && !tocNav.querySelector('a[href="#sec-related"]')) {
          tocNav.appendChild(el('a', { href: '#sec-related', text: '同类工具' }));
        }
      }).catch(()=>{});
    }
    const site = await window.SY.settings();
    document.body.setAttribute('data-title-locked', '');
    const siteName = (site && site.siteName) || '拾用';
    document.title = `${resource.name} · ${siteName}`;
    const meta = document.querySelector('meta[name="description"]');
    if (meta) meta.setAttribute('content', resource.summary || `${resource.name} · ${siteName}`);
  }

  async function init() {
    const ticket = ++requestSequence;
    const id = resourceId();
    if (!id) {
      fail({ kind: 'notfound' });
      return;
    }
    root.setAttribute('aria-busy', 'true');
    try {
      const data = await api(`/api/resources/${encodeURIComponent(id)}`);
      if (ticket !== requestSequence) return;
      root.removeAttribute('aria-busy');
      render(data.resource);
    } catch (error) {
      if (ticket !== requestSequence) return;
      if (error && error.name === 'AbortError') return;
      const status = error && typeof error.status === 'number' ? error.status : 0;
      if (status === 404) fail({ kind: 'notfound' });
      else if (status === 0 || status >= 500) fail({ kind: status ? 'server' : 'network' });
      else fail({ kind: 'server' });
    }
  }

  if (resource404) fail({ kind: 'notfound' });
  else init();
})();
