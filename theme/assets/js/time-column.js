/**
 * 時間の柱。
 *
 * partials/time-column.hbs が出す記事の層(公開日の降順)に、次の 3 つを足す。
 *   1. 前の記事から空いた日数を層の厚み(--gap)にし、60 日を超える空白には日数を書く
 *   2. assets/graph.json から「後の記事に読み返された回数」を灯りの大きさ(--n)にし、
 *      記事どうしの関係を光の線から左へふくらむ弧で描く。本人の引用は常に実線で描き、
 *      機械の推定は記事を指した(フォーカスした)ときだけ破線で描く
 *   3. 末尾の [data-column-more] が近づいたら次のページの層を継ぎ足す
 * 層の色と並びはテンプレートと CSS だけで成り立つため、JavaScript が無効でも一覧として読める。
 *
 * 記事ページでは、後の記事からの読みを [data-sediment] に薄い層として積む。
 * graph.json の取得に失敗した場合は console.error に出し、弧と灯りの大きさだけを省く。
 */
(function () {
    const SVG_NS = 'http://www.w3.org/2000/svg';
    const MS_PER_DAY = 864e5;
    const JST_OFFSET = 9 * 36e5;
    const HIATUS_DAYS = 60;
    const GAP_PER_DAY = 3.2;
    const GAP_MAX = 440;
    /** 弧を描くのに必要な、光の線より左の余白(px) */
    const ARC_ROOM_MIN = 80;

    /** 空いた日数を層の厚み(px)に変える */
    function bedGap(days) {
        return Math.min(GAP_MAX, Math.max(0, days) * GAP_PER_DAY);
    }

    /** 公開日時を日本時間の年と月に変える。解釈できなければ null */
    function depthOf(iso) {
        const time = Date.parse(iso);
        if (Number.isNaN(time)) {
            return null;
        }
        const date = new Date(time + JST_OFFSET);
        return {year: date.getUTCFullYear(), month: date.getUTCMonth() + 1};
    }

    /** 関係の一覧。同じ相手への本人の引用と機械の推定が重なるときは本人の引用だけを残す */
    function collectEdges(posts) {
        return posts.flatMap(function (post) {
            const cited = new Set(post.refs);
            return post.refs.map(function (slug) {
                return {from: post.slug, to: slug, human: true};
            }).concat(post.inferredRefs.filter(function (ref) {
                return !cited.has(ref.slug);
            }).map(function (ref) {
                return {from: post.slug, to: ref.slug, human: false};
            }));
        });
    }

    /** 記事ごとの、後の記事に読み返された回数 */
    function countReadings(posts) {
        return collectEdges(posts).reduce(function (counts, edge) {
            counts[edge.to] = (counts[edge.to] || 0) + 1;
            return counts;
        }, {});
    }

    /** 光の線(x)の上の 2 点を結ぶ、左へふくらむ弧 */
    function arcPath(x, y1, y2) {
        const length = Math.abs(y2 - y1);
        const bulge = Math.min(x, 20 + Math.sqrt(length) * 4.2);
        const lead = length * 0.22;
        return 'M' + x + ' ' + y1 + 'C' + (x - bulge) + ' ' + (y1 + lead) + ' ' + (x - bulge) + ' ' + (y2 - lead) + ' ' + x + ' ' + y2;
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

    /** 層の厚みと空白の日数を入れる。処理済みの行は飛ばす */
    function settle(rows, hiatusLabel) {
        rows.forEach(function (row, index) {
            if (index === 0 || row.style.getPropertyValue('--gap')) {
                return;
            }
            const days = Math.round((Date.parse(rows[index - 1].dataset.published) - Date.parse(row.dataset.published)) / MS_PER_DAY);
            row.style.setProperty('--gap', bedGap(days) + 'px');
            if (days > HIATUS_DAYS) {
                const note = document.createElement('p');
                note.className = 'gh-column-hiatus';
                note.textContent = hiatusLabel.replace('%', days);
                row.prepend(note);
            }
        });
    }

    /** 弧の色。堆積物から岩に変わる高さで、灯りの色と同じように切り替える */
    function currentGradient(column) {
        const top = column.getBoundingClientRect().top;
        const beds = Array.from(column.querySelectorAll('[data-slug]'), function (row) {
            return {top: row.getBoundingClientRect().top - top, color: getComputedStyle(row.querySelector('[data-column-lamp]')).backgroundColor};
        });
        const height = column.offsetHeight;
        const gradient = document.createElementNS(SVG_NS, 'linearGradient');
        const attributes = {id: 'gh-column-current', gradientUnits: 'userSpaceOnUse', x1: 0, y1: 0, x2: 0, y2: height};
        Object.keys(attributes).forEach(function (name) {
            gradient.setAttribute(name, attributes[name]);
        });
        const addStop = function (y, color) {
            const stop = document.createElementNS(SVG_NS, 'stop');
            stop.setAttribute('offset', y / height);
            stop.setAttribute('stop-color', color);
            gradient.appendChild(stop);
        };
        beds.forEach(function (bed, index) {
            if (index === 0) {
                addStop(0, bed.color);
            } else if (bed.color !== beds[index - 1].color) {
                addStop(bed.top, beds[index - 1].color);
                addStop(bed.top, bed.color);
            }
        });
        return gradient;
    }

    /** 弧を描き直す。focus があれば、その記事の関係だけを推定も含めて描く */
    function draw(column, edges, focus) {
        const svg = column.querySelector('[data-column-arcs]');
        const spots = {};
        const top = column.getBoundingClientRect().top;
        let x = 0;
        column.querySelectorAll('[data-column-lamp]').forEach(function (lamp) {
            const box = lamp.getBoundingClientRect();
            const row = lamp.closest('[data-slug]');
            x = box.left + box.width / 2;
            spots[row.dataset.slug] = {y: box.top + box.height / 2 - top};
        });
        svg.textContent = '';
        if (x < ARC_ROOM_MIN) {
            return;
        }
        svg.appendChild(currentGradient(column));
        edges.forEach(function (edge) {
            const from = spots[edge.from];
            const to = spots[edge.to];
            const related = edge.from === focus || edge.to === focus;
            if (!from || !to || (focus ? !related : !edge.human)) {
                return;
            }
            const path = document.createElementNS(SVG_NS, 'path');
            path.setAttribute('d', arcPath(x, from.y, to.y));
            path.setAttribute('class', edge.human ? 'gh-column-arc' : 'gh-column-arc is-inferred');
            svg.appendChild(path);
        });
    }

    function initColumn(column) {
        const list = column.querySelector('[data-column-rows]');
        const rows = function () {
            return Array.from(list.children);
        };
        let edges = [];
        let counts = {};
        let frame = 0;

        function refresh() {
            settle(rows(), column.dataset.hiatusLabel);
            rows().forEach(function (row) {
                row.style.setProperty('--n', counts[row.dataset.slug] || 0);
            });
            draw(column, edges, null);
        }

        function focusRow(event) {
            const row = event.target.closest('[data-slug]');
            const active = event.type === 'pointerover' || event.type === 'focusin';
            draw(column, edges, active && row ? row.dataset.slug : null);
        }

        settle(rows(), column.dataset.hiatusLabel);
        ['pointerover', 'pointerout', 'focusin', 'focusout'].forEach(function (type) {
            list.addEventListener(type, focusRow);
        });
        new ResizeObserver(function () {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(function () {
                draw(column, edges, null);
            });
        }).observe(list);
        loadPosts(column.dataset.graphUrl).then(function (posts) {
            edges = collectEdges(posts);
            counts = countReadings(posts);
            refresh();
        }).catch(function (error) {
            console.error('[time-column] ' + error.message);
        });
        initMore(column, list, refresh);
    }

    /** 次のページの層を継ぎ足す。失敗したらリンクを残し、読者が自分で進めるようにする */
    function initMore(column, list, onAppend) {
        const more = column.querySelector('[data-column-more]');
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
                next.querySelectorAll('[data-column-rows] > [data-slug]').forEach(function (row) {
                    if (!known.has(row.dataset.slug)) {
                        list.appendChild(document.importNode(row, true));
                    }
                });
                onAppend();
                const nextLink = next.querySelector('[data-column-more] a');
                if (nextLink) {
                    link.href = nextLink.href;
                    observer.observe(more);
                } else {
                    more.remove();
                }
            }).catch(function (error) {
                console.error('[time-column] ' + error.message);
            });
        }, {rootMargin: '1200px'});
        observer.observe(more);
    }

    /** 記事ページの上端に、後の記事からの読みを薄い層として積む(新しい読みほど上) */
    function initSediment(sediment) {
        loadPosts(sediment.dataset.graphUrl).then(function (posts) {
            const slug = sediment.dataset.currentSlug;
            const readers = new Set(collectEdges(posts).filter(function (edge) {
                return edge.to === slug;
            }).map(function (edge) {
                return edge.from;
            }));
            const later = posts.filter(function (post) {
                return readers.has(post.slug);
            }).sort(function (a, b) {
                return Date.parse(b.publishedAt) - Date.parse(a.publishedAt);
            });
            later.forEach(function (post) {
                const depth = depthOf(post.publishedAt);
                const bed = document.createElement('span');
                bed.className = 'gh-bed gh-sediment-bed';
                bed.style.setProperty('--y', depth.year);
                bed.style.setProperty('--m', depth.month);
                sediment.appendChild(bed);
            });
            const note = document.querySelector('[data-readings-note]');
            if (note && later.length > 0) {
                note.textContent = note.dataset.label.replace('%', later.length);
                note.hidden = false;
            }
        }).catch(function (error) {
            console.error('[time-column] ' + error.message);
        });
    }

    window.TimeColumn = {arcPath: arcPath, bedGap: bedGap, collectEdges: collectEdges, countReadings: countReadings, depthOf: depthOf};

    if (typeof document !== 'undefined') {
        document.querySelectorAll('[data-time-column]').forEach(initColumn);
        document.querySelectorAll('[data-sediment]').forEach(initSediment);
    }
})();
