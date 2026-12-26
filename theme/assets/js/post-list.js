/**
 * 記事一覧と「後の記事からの読み」。
 *
 * partials/post-list.hbs が出す一覧(公開日の降順)に、次の 3 つを足す。
 *   1. 公開年が変わるところに年の見出しを置く
 *   2. assets/graph.json から、その記事を後で読み返した記事を下に付ける。記事の題や要約は変えない。
 *      本人の引用と機械の推定は、線の種類(CSS)と言葉の両方で区別する
 *   3. 末尾の [data-list-more] が近づいたら次のページの記事を継ぎ足す
 * 記事ページでは、読み返した記事の本数を [data-readings-note] に出す。
 * graph.json の取得に失敗した場合は console.error に出し、2 と本数だけを省く。
 */
(function () {
    const JST_OFFSET = 9 * 36e5;
    /** 一覧で 1 本の記事に付ける読みの上限。残りは記事ページの一覧へ案内する */
    const READINGS_MAX = 2;

    /** 公開日時を日本時間の Date(UTC のゲッターで読む)に変える。解釈できなければ null */
    function toJst(iso) {
        const time = Date.parse(iso);
        return Number.isNaN(time) ? null : new Date(time + JST_OFFSET);
    }

    function yearOf(iso) {
        const date = toJst(iso);
        return date && date.getUTCFullYear();
    }

    function dateText(iso) {
        const date = toJst(iso);
        return date.getUTCFullYear() + '年' + (date.getUTCMonth() + 1) + '月' + date.getUTCDate() + '日';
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
    function markYears(rows) {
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
                heading.textContent = year + '年';
                row.prepend(heading);
            }
        });
    }

    function readingItem(reading, labels) {
        const item = document.createElement('li');
        const link = document.createElement('a');
        item.className = reading.human ? 'gh-list-reading' : 'gh-list-reading is-inferred';
        link.href = new URL(reading.post.url).pathname;
        link.textContent = reading.post.title;
        const note = document.createElement('span');
        note.textContent = (reading.human ? labels.labelCited : labels.labelInferred).replace('%', dateText(reading.post.publishedAt));
        item.append(link, note);
        return item;
    }

    /** 記事の下に、後の記事からの読みを付ける。処理済みの行は飛ばす */
    function attachReadings(rows, readings, labels) {
        rows.forEach(function (row) {
            const found = readings[row.dataset.slug];
            if (!found || row.querySelector('.gh-list-readings')) {
                return;
            }
            const list = document.createElement('ul');
            list.className = 'gh-list-readings';
            found.slice(0, READINGS_MAX).forEach(function (reading) {
                list.appendChild(readingItem(reading, labels));
            });
            if (found.length > READINGS_MAX) {
                const item = document.createElement('li');
                const link = document.createElement('a');
                item.className = 'gh-list-reading is-inferred';
                link.href = row.dataset.url + '#readings';
                link.textContent = labels.labelRest.replace('%', found.length - READINGS_MAX);
                item.appendChild(link);
                list.appendChild(item);
            }
            row.appendChild(list);
        });
    }

    function initList(section) {
        const list = section.querySelector('[data-list-rows]');
        let readings = {};

        function refresh() {
            markYears(Array.from(list.children));
            attachReadings(Array.from(list.children), readings, section.dataset);
        }

        refresh();
        loadPosts(section.dataset.graphUrl).then(function (posts) {
            readings = collectReadings(posts);
            refresh();
        }).catch(function (error) {
            console.error('[post-list] ' + error.message);
        });
        initMore(section, list, refresh);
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
                const known = new Set(Array.from(list.children, function (row) {
                    return row.dataset.slug;
                }));
                next.querySelectorAll('[data-list-rows] > [data-slug]').forEach(function (row) {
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

    window.PostList = {collectReadings: collectReadings, yearOf: yearOf};

    if (typeof document !== 'undefined') {
        document.querySelectorAll('[data-post-list]').forEach(initList);
        document.querySelectorAll('[data-readings-note]').forEach(initReadingsNote);
    }
})();
