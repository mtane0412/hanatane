/**
 * 記事ページの本文下に出す、AI による要約と関連記事。
 *
 * partials/strata-layers.hbs は、本文で紹介した記事と、この記事を紹介した後の記事を JavaScript 無しで描画する。
 * このスクリプトは assets/graph.json の注釈(scripts/hyperstrata-sync.mjs が posts/strata/ から合成する)を読み、
 *   - 現在記事の要約を <details> に入れて表示する
 *   - 引用と注釈の関係を関連記事に足し、同じ記事を 1 行にまとめて新しい順に並べる
 * - つながりの種類(kind)は、続き(continues)と見直し(updates)では相手が後の記事か前の記事かで文言が変わるため、
 *   -later / -earlier を付けて区別する
 * - 限定記事の注釈は暗号化されていて summary と reason が null になる。要約は出さず、関連記事は説明なしの行にする
 * - graph.json の取得に失敗しても、サーバーが描画した行は残る(失敗は console.error に出す)
 * - 本文の表示を優先するため、取得は requestIdleCallback で遅らせ低優先度で行う
 */
(function () {
    /** 注釈の種類に、相手が後の記事(later)か前の記事(earlier)かを付ける。同じテーマ(revisits)は向きを持たない */
    function kindOf(type, direction) {
        return type === 'revisits' ? type : type + '-' + direction;
    }

    /**
     * サーバーが描画した行と graph.json の注釈から、要約と関連記事の表示データを組み立てる。
     *
     * 同じ記事に紹介と注釈の両方があるときは、つながりがより具体的に分かる注釈の種類を使う。
     * 一覧に無い関係先は無視する。
     *
     * @param {Array<object>} posts graph.json の記事配列
     * @param {string} currentSlug 現在記事の slug
     * @param {Array<{slug: string, title: string, url: string, publishedAt: string, kind: string}>} serverRows
     * @returns {{record: object|null, rows: Array<object>}} rows は公開日の新しい順
     */
    function buildRelatedView(posts, currentSlug, serverRows) {
        if (!Array.isArray(posts)) {
            throw new Error('posts は配列である必要があります');
        }
        const rows = new Map();
        const add = function (post, kind, reason) {
            rows.set(post.slug, {
                slug: post.slug,
                title: post.title,
                url: post.url,
                publishedAt: post.publishedAt,
                kind: kind,
                reason: reason || null
            });
        };
        serverRows.forEach(function (row) {
            add(row, row.kind);
        });

        const postBySlug = new Map(posts.map(function (post) {
            return [post.slug, post];
        }));
        const current = postBySlug.get(currentSlug);
        if (current) {
            current.refs.forEach(function (slug) {
                if (postBySlug.has(slug)) {
                    add(postBySlug.get(slug), 'cites');
                }
            });
            posts.forEach(function (post) {
                if (post.refs.includes(currentSlug)) {
                    add(post, 'cited-by');
                }
            });
            current.inferredRefs.forEach(function (ref) {
                if (postBySlug.has(ref.slug)) {
                    add(postBySlug.get(ref.slug), kindOf(ref.type, 'earlier'), ref.reason);
                }
            });
            posts.forEach(function (post) {
                post.inferredRefs.forEach(function (ref) {
                    if (ref.slug === currentSlug) {
                        add(post, kindOf(ref.type, 'later'), ref.reason);
                    }
                });
            });
        }
        return {
            record: current && current.summary ? {
                summary: current.summary,
                annotator: current.annotator || null,
                annotatedAt: current.annotatedAt || null
            } : null,
            rows: Array.from(rows.values()).sort(function (a, b) {
                return Date.parse(b.publishedAt) - Date.parse(a.publishedAt);
            })
        };
    }

    function loadPosts(url) {
        return fetch(url, {priority: 'low'}).then(function (response) {
            if (!response.ok) {
                throw new Error('graph.json の取得に失敗しました: ' + response.status + ' ' + url);
            }
            return response.json();
        }).then(function (data) {
            if (!data || !Array.isArray(data.posts)) {
                throw new Error('graph.json に posts 配列がありません');
            }
            return data.posts;
        });
    }

    /** サーバーが描画した行を読み取る */
    function readRows(list) {
        return Array.from(list.querySelectorAll('li[data-slug]'), function (item) {
            const link = item.querySelector('a');
            return {
                slug: item.dataset.slug,
                title: link.textContent,
                url: link.getAttribute('href'),
                publishedAt: item.querySelector('time').getAttribute('datetime'),
                kind: item.dataset.kind
            };
        });
    }

    /** 日本時間の日付を <time> にする */
    function createTime(iso) {
        const time = document.createElement('time');
        time.dateTime = iso;
        time.textContent = new Date(iso).toLocaleDateString(document.documentElement.lang || undefined, {dateStyle: 'long', timeZone: 'Asia/Tokyo'});
        return time;
    }

    /** つながりの文言。data-label-continues-later のような属性から引く */
    function labelOf(section, kind) {
        return section.getAttribute('data-label-' + kind) || kind;
    }

    function renderRow(section, row) {
        const item = document.createElement('li');
        const meta = document.createElement('span');
        const label = document.createElement('span');
        const link = document.createElement('a');
        item.className = 'gh-strata-layer';
        item.dataset.slug = row.slug;
        item.dataset.kind = row.kind;
        meta.className = 'gh-strata-layer-meta';
        label.textContent = labelOf(section, row.kind);
        meta.append(label, createTime(row.publishedAt));
        link.className = 'gh-strata-layer-title';
        link.href = row.url;
        link.textContent = row.title;
        item.append(meta, link);
        if (row.reason) {
            const reason = document.createElement('span');
            reason.className = 'gh-strata-layer-reason';
            reason.textContent = row.reason;
            item.appendChild(reason);
        }
        return item;
    }

    function renderRecord(section, record) {
        const details = section.querySelector('[data-strata-record]');
        const meta = details.querySelector('[data-strata-record-meta]');
        details.querySelector('[data-strata-record-summary]').textContent = record.summary;
        meta.textContent = '';
        if (record.annotator) {
            const annotator = document.createElement('span');
            annotator.textContent = record.annotator;
            meta.appendChild(annotator);
        }
        if (record.annotatedAt) {
            meta.appendChild(createTime(record.annotatedAt));
        }
        details.hidden = false;
    }

    function init(section) {
        const list = section.querySelector('[data-strata-layers-list]');
        const schedule = window.requestIdleCallback || function (callback) {
            return window.setTimeout(callback, 1);
        };
        schedule(function () {
            loadPosts(section.dataset.strataGraphUrl).then(function (posts) {
                const view = buildRelatedView(posts, section.dataset.currentSlug, readRows(list));
                if (view.record) {
                    renderRecord(section, view.record);
                }
                list.replaceChildren.apply(list, view.rows.map(function (row) {
                    return renderRow(section, row);
                }));
            }).catch(function (error) {
                console.error('[strata-layers] ' + error.message);
            });
        });
    }

    window.HyperstrataLayers = {buildRelatedView: buildRelatedView};

    if (typeof document !== 'undefined') {
        document.querySelectorAll('[data-strata-layers]').forEach(init);
    }
})();
