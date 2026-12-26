/**
 * 記事の索引。
 *
 * partials/post-list.hbs が出す一覧(公開日の降順、1 記事 1 行)に、次の 4 つを足す。
 *   1. 公開年が変わるところに年の見出しを置く
 *   2. assets/graph.json から、後の記事に参照された数を行の右端に置く
 *   3. 記事を指す(フォーカスする)と、関係のある記事だけを残してほかを薄くし、右の欄に画像・要約・関係のある記事を出す。
 *      本人の引用は実線、機械の推定は破線の下線で区別する(CSS)
 *   4. 末尾の [data-list-more] が近づいたら次のページの記事を継ぎ足す
 * 記事ページでは、参照した記事の本数を [data-readings-note] に出す。
 * 要約と画像は、右の欄が出る幅の画面でだけ Content API から取る。
 * graph.json や Content API の取得に失敗した場合は console.error に出し、関係に関わる表示だけを省く。
 */
(function () {
    const JST_OFFSET = 9 * 36e5;

    /** 公開日時を日本時間の Date(UTC のゲッターで読む)に変える。解釈できなければ null */
    function toJst(iso) {
        const time = Date.parse(iso);
        return Number.isNaN(time) ? null : new Date(time + JST_OFFSET);
    }

    function yearOf(iso) {
        const date = toJst(iso);
        return date && date.getUTCFullYear();
    }

    /** 記事ごとの、後の記事からの読み(新しい順)。同じ記事からの引用と推定が重なるときは引用だけを残す */
    function collectReadings(posts) {
        const readings = {};
        const add = function (slug, post, human) {
            (readings[slug] = readings[slug] || []).push({post: post, human: human});
        };
        posts.slice().sort(function (a, b) {
            return Date.parse(b.publishedAt) - Date.parse(a.publishedAt);
        }).forEach(function (post) {
            const cited = new Set(post.refs);
            cited.forEach(function (slug) {
                add(slug, post, true);
            });
            new Set(post.inferredRefs.map(function (ref) {
                return ref.slug;
            })).forEach(function (slug) {
                if (!cited.has(slug)) {
                    add(slug, post, false);
                }
            });
        });
        return readings;
    }

    /** 記事ごとの、関係のある記事。引用した側・された側の両方から引ける({slug: {相手の slug: 'cited' | 'inferred'}}) */
    function collectRelations(posts) {
        const relations = {};
        const readings = collectReadings(posts);
        const link = function (from, to, kind) {
            relations[from] = relations[from] || {};
            if (relations[from][to] !== 'cited') {
                relations[from][to] = kind;
            }
        };
        Object.keys(readings).forEach(function (slug) {
            readings[slug].forEach(function (reading) {
                const kind = reading.human ? 'cited' : 'inferred';
                link(slug, reading.post.slug, kind);
                link(reading.post.slug, slug, kind);
            });
        });
        return relations;
    }

    /** このサイトに置いた画像は、Ghost が作る横 600px の縮小版の URL にする。外部の画像はそのまま使う */
    function thumbnailOf(url, siteOrigin) {
        const local = siteOrigin + '/content/images/';
        return url && url.startsWith(local) ? url.replace(local, local + 'size/w600/format/webp/') : url;
    }

    /** 右の欄に出す要約と画像({slug: {excerpt, feature_image}}) */
    async function loadDetails(apiUrl, apiKey) {
        const details = {};
        let page = 1;
        while (page) {
            const query = new URLSearchParams({key: apiKey, fields: 'slug,excerpt,custom_excerpt,feature_image', limit: '100', page: page});
            const response = await fetch(apiUrl.replace(/\/?$/, '/') + 'posts/?' + query);
            if (!response.ok) {
                throw new Error('要約の取得に失敗しました: ' + response.status);
            }
            const body = await response.json();
            body.posts.forEach(function (post) {
                details[post.slug] = post;
            });
            page = body.meta.pagination.next;
        }
        return details;
    }

    function loadPosts(url) {
        return fetch(url, {priority: 'low'}).then(function (response) {
            if (!response.ok) {
                throw new Error('graph.json を取得できませんでした(' + response.status + ')');
            }
            return response.json();
        }).then(function (data) {
            if (!data || !Array.isArray(data.posts)) {
                throw new Error('graph.json の形式が不正です');
            }
            return data.posts;
        });
    }

    /** 公開年が変わる行の頭に年を置く。各ページの先頭行はテンプレートが年を出すため、継ぎ足して前の行と同じ年になったら外す */
    function markYears(rows, label) {
        rows.forEach(function (row, index) {
            const year = yearOf(row.dataset.published);
            const existing = row.querySelector('.gh-list-year');
            if (!year || (index > 0 && yearOf(rows[index - 1].dataset.published) === year)) {
                if (existing) {
                    existing.remove();
                }
                return;
            }
            row.classList.add('is-year-start');
            if (!existing) {
                const heading = document.createElement('p');
                heading.className = 'gh-list-year';
                heading.textContent = label.replace('%', year);
                row.prepend(heading);
            }
        });
    }

    /** 後の記事から参照された数を行の右端に置く。処理済みの行は飛ばす */
    function markCounts(rows, readings, label) {
        rows.forEach(function (row) {
            const found = readings[row.dataset.slug];
            if (!found || row.querySelector('.gh-list-count')) {
                return;
            }
            const link = document.createElement('a');
            link.className = 'gh-list-count';
            link.href = row.dataset.url + '#gh-strata-readings';
            link.textContent = label.replace('%', found.length);
            row.appendChild(link);
        });
    }

    /** 指した記事と関係のある行だけを残し、ほかを薄くする。row が null なら元に戻す */
    function trace(section, rows, row, relations) {
        const related = (row && relations[row.dataset.slug]) || null;
        section.classList.toggle('is-tracing', Boolean(related));
        rows.forEach(function (other) {
            const kind = related && related[other.dataset.slug];
            other.classList.toggle('is-on', other === row);
            other.classList.toggle('is-cited', kind === 'cited');
            other.classList.toggle('is-inferred', kind === 'inferred');
        });
    }

    /** 右の欄に、画像・要約・関係のある記事を出す。関係のある記事は画面の外にあることも多いため、題も並べる */
    function renderPreview(preview, row, detail, relations, posts, label) {
        preview.textContent = '';
        if (!row) {
            return;
        }
        if (detail && detail.feature_image) {
            const image = document.createElement('img');
            image.src = thumbnailOf(detail.feature_image, location.origin);
            image.alt = '';
            preview.appendChild(image);
        }
        if (detail) {
            const excerpt = document.createElement('p');
            excerpt.textContent = detail.custom_excerpt || detail.excerpt;
            preview.appendChild(excerpt);
        }
        const related = relations[row.dataset.slug];
        if (!related) {
            return;
        }
        const heading = document.createElement('p');
        const list = document.createElement('ul');
        heading.className = 'gh-list-preview-heading';
        heading.textContent = label;
        posts.filter(function (post) {
            return related[post.slug];
        }).forEach(function (post) {
            const item = document.createElement('li');
            const title = document.createElement('span');
            title.className = 'is-' + related[post.slug];
            title.textContent = post.title;
            item.appendChild(title);
            list.appendChild(item);
        });
        preview.append(heading, list);
    }

    function initList(section) {
        const list = section.querySelector('[data-list-rows]');
        const preview = section.querySelector('[data-list-preview]');
        let posts = [];
        let readings = {};
        let relations = {};
        let details = {};
        let detailsRequested = false;
        let current = null;

        function rows() {
            return Array.from(list.children);
        }

        function refresh() {
            markYears(rows(), section.dataset.labelYear);
            markCounts(rows(), readings, section.dataset.labelCount);
        }

        /** 要約と画像を 1 度だけ取る。右の欄が隠れる幅では取らず、画面を広げて行を指したときに取る */
        function requestDetails() {
            if (detailsRequested || getComputedStyle(preview).display === 'none') {
                return;
            }
            detailsRequested = true;
            loadDetails(section.dataset.apiUrl, section.dataset.apiKey).then(function (loaded) {
                details = loaded;
                render(current);
            }).catch(function (error) {
                console.error('[post-list] ' + error.message);
            });
        }

        function show(row) {
            if (row === current) {
                return;
            }
            current = row;
            requestDetails();
            render(row);
        }

        function render(row) {
            trace(section, rows(), row, relations);
            renderPreview(preview, row, row && details[row.dataset.slug], relations, posts, section.dataset.labelRelated);
        }

        refresh();
        list.addEventListener('pointerover', function (event) {
            // タッチでは指した直後に記事へ移るため、薄くする動きを挟まない
            if (event.pointerType === 'mouse') {
                show(event.target.closest('[data-slug]'));
            }
        });
        list.addEventListener('pointerleave', function () {
            show(null);
        });
        list.addEventListener('focusin', function (event) {
            show(event.target.closest('[data-slug]'));
        });
        list.addEventListener('focusout', function () {
            show(null);
        });
        loadPosts(section.dataset.graphUrl).then(function (loaded) {
            posts = loaded;
            readings = collectReadings(posts);
            relations = collectRelations(posts);
            refresh();
            render(current);
        }).catch(function (error) {
            console.error('[post-list] ' + error.message);
        });
        requestDetails();
        // 行を指したまま画面を広げた場合にも、要約と画像を取る
        window.addEventListener('resize', requestDetails);
        initMore(section, list, function () {
            refresh();
            render(current);
        });
    }

    /** 次のページの記事を継ぎ足す。失敗したらリンクを残し、読者が自分で進めるようにする */
    function initMore(section, list, onAppend) {
        const more = section.querySelector('[data-list-more]');
        if (!more) {
            return;
        }
        const observer = new IntersectionObserver(function (entries) {
            if (!entries[0].isIntersecting) {
                return;
            }
            observer.disconnect();
            const link = more.querySelector('a');
            fetch(link.href).then(function (response) {
                if (!response.ok) {
                    throw new Error('次のページを取得できませんでした(' + response.status + ')');
                }
                return response.text();
            }).then(function (html) {
                const next = new DOMParser().parseFromString(html, 'text/html');
                const rows = next.querySelectorAll('[data-list-rows] > [data-slug]');
                if (!rows.length) {
                    throw new Error('次のページに記事の一覧がありませんでした');
                }
                const known = new Set(Array.from(list.children, function (row) {
                    return row.dataset.slug;
                }));
                rows.forEach(function (row) {
                    if (!known.has(row.dataset.slug)) {
                        list.appendChild(document.importNode(row, true));
                    }
                });
                onAppend();
                const nextLink = next.querySelector('[data-list-more] a');
                if (nextLink) {
                    link.href = nextLink.href;
                    observer.observe(more);
                } else {
                    more.remove();
                }
            }).catch(function (error) {
                console.error('[post-list] ' + error.message);
            });
        }, {rootMargin: '1200px'});
        observer.observe(more);
    }

    /** 記事ページの日付の横に、読み返した記事の本数を出す */
    function initReadingsNote(note) {
        loadPosts(note.dataset.graphUrl).then(function (posts) {
            const found = collectReadings(posts)[note.dataset.currentSlug];
            if (found) {
                note.textContent = note.dataset.label.replace('%', found.length);
                note.hidden = false;
            }
        }).catch(function (error) {
            console.error('[post-list] ' + error.message);
        });
    }

    window.PostList = {collectReadings: collectReadings, collectRelations: collectRelations, thumbnailOf: thumbnailOf, yearOf: yearOf};

    if (typeof document !== 'undefined') {
        document.querySelectorAll('[data-post-list]').forEach(initList);
        document.querySelectorAll('[data-readings-note]').forEach(initReadingsNote);
    }
})();
