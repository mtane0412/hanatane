/**
 * partials/strata-layers.hbs(記事ページの本文下: 要約・関連記事・前後の記事)と
 * assets/js/strata-layers.js(注釈の追加・重複の統合・並べ替え)のテスト。
 *
 * パーシャルは Ghost 本体のヘルパー群が使えないため、素の Handlebars で描画し、
 * Ghost のヘルパー `next_post` / `prev_post` / `get` / `foreach` / `match` / `t` / `date` / `asset` を
 * スタブとして登録する(scripts/head-title.test.mjs と同じ方式)。
 * JS はブラウザ向けに gulp で連結されるため node:vm で読み込み、window.HyperstrataLayers に
 * 公開された純粋関数を検証する。DOM 操作(描画)はテスト対象外とする。
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import Handlebars from 'handlebars';

const パーシャル = readFileSync(new URL('../partials/strata-layers.hbs', import.meta.url), 'utf8');
const スクリプト = readFileSync(new URL('../assets/js/strata-layers.js', import.meta.url), 'utf8');

const 現在記事 = {
    slug: 'implementation-hyperstrata',
    title: 'Hyperstrataの地層を考える',
    published_at: '2026-09-10T12:24:41.000Z',
    tags: [
        {slug: 'hash-ref-hyperstrata', description: 'hyperstrata'},
        {slug: 'tech', description: ''}
    ]
};
const 上の記事 = {slug: 'writing-focus', title: '「書くことに集中する」を作る', url: '/writing-focus/', published_at: '2026-09-12T02:00:00.000Z'};
const 下の記事 = {slug: 'hyperstrata', title: 'immutableなノートを堆積する', url: '/hyperstrata/', published_at: '2026-09-09T11:00:41.000Z'};
const 引用元の記事 = {slug: 'window-film', title: '縁側の窓に目隠しシートを貼った(猫のストレス対策)', url: '/window-film/', published_at: '2026-04-06T12:54:38.000Z'};

/**
 * パーシャルを記事コンテキストで描画する。
 *
 * @param {object} 引数
 * @param {object|null} 引数.next - next_post ヘルパーが返す新しい記事(無ければ null)
 * @param {object|null} 引数.prev - prev_post ヘルパーが返す古い記事(無ければ null)
 * @param {Array<object>} 引数.citing - get ヘルパーが「現在記事を引用している記事」として返す記事
 * @param {Array<object>} 引数.referenced - get ヘルパーが「引用タグの slug に一致する記事」として返す記事
 * @param {object} [引数.post] - 描画する記事(既定は 現在記事)
 * @returns {string} 描画結果
 */
function 描画({next = null, prev = null, citing = [], referenced = [], post = 現在記事}) {
    const hbs = Handlebars.create();
    hbs.registerHelper('t', text => text);
    hbs.registerHelper('asset', path => '/assets/' + path);
    hbs.registerHelper('date', function () {
        return this.published_at.slice(0, 10);
    });
    hbs.registerHelper('next_post', function (options) {
        return next ? options.fn(next) : options.inverse(this);
    });
    hbs.registerHelper('prev_post', function (options) {
        return prev ? options.fn(prev) : options.inverse(this);
    });
    hbs.registerHelper('foreach', function (items, options) {
        return (items || []).map(item => options.fn(item)).join('');
    });
    hbs.registerHelper('match', function (value, operator, expected, options) {
        assert.equal(operator, '~^');
        return String(value).startsWith(expected) ? options.fn(this) : options.inverse(this);
    });
    hbs.registerHelper('get', function (resource, options) {
        assert.equal(resource, 'posts');
        // Ghost の get ヘルパーは filter 内の {{slug}} 等を現在の文脈で展開する。スタブでも同じ展開をする
        const filter = options.hash.filter.replace(/\{\{(\w+)\}\}/g, (_, key) => this[key]);
        let posts;
        if (filter.startsWith('tags:hash-ref-')) {
            assert.equal(filter, `tags:hash-ref-${post.slug}`);
            posts = citing;
        } else {
            const slug = filter.match(/^slug:'([^']+)'$/)[1];
            posts = referenced.filter(candidate => candidate.slug === slug);
        }
        return options.fn(this, {blockParams: [posts]});
    });
    return hbs.compile(パーシャル)(post);
}

/** 描画結果から、関連記事の <li> と前後の記事の <nav> を取り出す */
function 関連記事の行(html) {
    const list = html.match(/<ul[^>]*data-strata-layers-list[^>]*>([\s\S]*?)<\/ul>/)[1];
    return list.split('<li').slice(1).map(item => '<li' + item);
}
function 前後の記事(html) {
    return html.match(/<nav[\s\S]*?<\/nav>/)[0];
}

test('前後の記事は関連記事に混ぜず、その下に「前の記事」「次の記事」として分けて出す', () => {
    const html = 描画({next: 上の記事, prev: 下の記事});
    assert.equal(関連記事の行(html).length, 0);
    const nav = 前後の記事(html);
    assert.ok(html.indexOf('<nav') > html.indexOf('data-strata-layers-list'));
    assert.match(nav, /rel="prev" href="\/hyperstrata\/"/);
    assert.match(nav, /rel="next" href="\/writing-focus\/"/);
    assert.ok(nav.indexOf('Previous post') < nav.indexOf('Next post'));
});

test('本文で紹介した記事と、この記事を紹介した記事を、JavaScript 無しでも関連記事に出す', () => {
    const 行 = 関連記事の行(描画({referenced: [下の記事, 引用元の記事], citing: [上の記事]}));
    assert.equal(行.length, 2);
    assert.ok(行[0].includes('data-slug="writing-focus"') && 行[0].includes('data-kind="cited-by"') && 行[0].includes('>Mentions this post<'), 行[0]);
    assert.ok(行[1].includes('data-slug="hyperstrata"') && 行[1].includes('data-kind="cites"') && 行[1].includes('>Mentioned in this post<'), 行[1]);
});

test('要約(details)は関連記事より前に hidden で置き、JS が中身を入れてから表示する', () => {
    const html = 描画({});
    assert.ok(html.indexOf('data-strata-record') < html.indexOf('data-strata-layers-list'));
    assert.match(html, /<details[^>]*data-strata-record[^>]*hidden/);
    assert.ok(html.includes('Summary by AI'), html);
});

test('JS が使う slug・graph.json の URL と、つながりの種類ごとの文言を data 属性で渡す', () => {
    const html = 描画({});
    assert.ok(html.includes('data-current-slug="implementation-hyperstrata"'), html);
    assert.ok(html.includes('data-strata-graph-url="/assets/graph.json"'), html);
    ['cites', 'cited-by', 'continues-later', 'continues-earlier', 'revisits', 'updates-later', 'updates-earlier'].forEach(kind => {
        assert.match(html, new RegExp(`data-label-${kind}="[^"]+"`));
    });
});

test('読者に見せる文言に、地層の比喩や、向きの分からない言葉を使わない', () => {
    const 訳 = JSON.parse(readFileSync(new URL('../locales-local/ja.json', import.meta.url), 'utf8'));
    const 使う文言 = [パーシャル, ...['../post.hbs', '../partials/post-list.hbs'].map(path => readFileSync(new URL(path, import.meta.url), 'utf8'))]
        .flatMap(template => [...template.matchAll(/\{\{t "([^"]+)"/g)].map(match => match[1]));
    使う文言.forEach(key => assert.ok(訳[key], `${key} の訳がありません`));
    使う文言.forEach(key => assert.doesNotMatch(訳[key], /発掘|地層|層|再訪|参照|^更新$|この後の|この前の/));
});

test('前後の記事も関連記事も無ければ <li> も前後のリンクも出さない', () => {
    const html = 描画({});
    assert.ok(!html.includes('<li'), html);
    assert.ok(!前後の記事(html).includes('<a'), html);
});

test('タイトルに含まれる HTML 特殊文字はエスケープする', () => {
    assert.ok(描画({next: {...上の記事, title: 'A & B <C>'}}).includes('A &amp; B &lt;C&gt;'));
});

/** strata-layers.js をブラウザ環境なしで評価する。別レルムの値は JSON を経由して正規化する */
function 組み立てる(...args) {
    const window = {};
    vm.runInNewContext(スクリプト, {window});
    return JSON.parse(JSON.stringify(window.HyperstrataLayers.buildRelatedView(...args)));
}

const 記事一覧 = [
    {
        slug: 'writing-focus',
        title: '「書くことに集中する」を作る',
        url: '/writing-focus/',
        publishedAt: '2026-09-12T02:00:00.000Z',
        refs: ['implementation-hyperstrata'],
        inferredRefs: [{slug: 'implementation-hyperstrata', type: 'continues', reason: '前回明確になった分業を仕組みとして実装した続報である。'}],
        summary: null
    },
    {
        slug: 'implementation-hyperstrata',
        title: 'Hyperstrataの地層を考える',
        url: '/implementation-hyperstrata/',
        publishedAt: '2026-09-10T12:24:41.000Z',
        refs: ['hyperstrata'],
        inferredRefs: [
            {slug: 'hyperstrata', type: 'continues', reason: '前回取り込んだ Hyperstrata の実装について続報として説明している。'},
            {slug: 'went-to-special-exhibition', type: 'revisits', reason: '企画展で見た土器の話題に別の経験から戻っている。'}
        ],
        summary: '地層のメタファーを素直に実装した考えを述べた記事の要約。',
        annotator: 'claude-sonnet-5',
        annotatedAt: '2026-09-10T13:00:00Z'
    },
    {
        slug: 'hyperstrata',
        title: 'immutableなノートを堆積する',
        url: '/hyperstrata/',
        publishedAt: '2026-09-09T11:00:41.000Z',
        refs: [],
        inferredRefs: [],
        summary: null
    },
    {
        slug: 'went-to-special-exhibition',
        title: '「大船渡市の縄文土器ほぼ全部展」に行ってきた',
        url: '/went-to-special-exhibition/',
        publishedAt: '2026-05-01T00:00:00.000Z',
        refs: [],
        inferredRefs: [],
        summary: null
    }
];

/** サーバー(パーシャル)が描画した行を DOM から読み取った形 */
const サーバーの行 = [
    {slug: 'writing-focus', title: '「書くことに集中する」を作る', url: '/writing-focus/', publishedAt: '2026-09-12T02:00:00.000Z', kind: 'cited-by'},
    {slug: 'hyperstrata', title: 'immutableなノートを堆積する', url: '/hyperstrata/', publishedAt: '2026-09-09T11:00:41.000Z', kind: 'cites'}
];
const 種類 = view => view.rows.map(row => [row.slug, row.kind]);

test('graph.json が無くても、サーバーが描画した行をそのまま使う', () => {
    const view = 組み立てる([], 'implementation-hyperstrata', サーバーの行);
    assert.equal(view.record, null);
    assert.deepEqual(種類(view), [['writing-focus', 'cited-by'], ['hyperstrata', 'cites']]);
});

test('同じ記事は 1 行にまとめ、紹介よりも具体的なつながりの種類を、時間の向きを付けて出す', () => {
    const view = 組み立てる(記事一覧, 'implementation-hyperstrata', サーバーの行);
    assert.deepEqual(種類(view), [
        ['writing-focus', 'continues-later'],
        ['hyperstrata', 'continues-earlier'],
        ['went-to-special-exhibition', 'revisits']
    ]);
    assert.equal(view.rows[0].reason, '前回明確になった分業を仕組みとして実装した続報である。');
});

test('引用タグが付いていなくても、graph.json にある引用は両方の向きで出す', () => {
    const posts = 記事一覧.map(post => ({...post, inferredRefs: []}));
    assert.deepEqual(種類(組み立てる(posts, 'implementation-hyperstrata', [])), [['writing-focus', 'cited-by'], ['hyperstrata', 'cites']]);
});

test('見直しのつながりにも時間の向きを付ける', () => {
    const posts = 記事一覧.map(post => ({...post, inferredRefs: post.inferredRefs.map(ref => ({...ref, type: 'updates'}))}));
    assert.deepEqual(種類(組み立てる(posts, 'implementation-hyperstrata', [])).slice(0, 2), [['writing-focus', 'updates-later'], ['hyperstrata', 'updates-earlier']]);
});

test('関連記事は新しい順に並べる', () => {
    const 行 = ['2026-01-01', '2026-12-01', '2026-09-01'].map(day => ({slug: day, title: day, url: `/${day}/`, publishedAt: `${day}T00:00:00.000Z`, kind: 'cites'}));
    assert.deepEqual(組み立てる([], 'implementation-hyperstrata', 行).rows.map(row => row.slug), ['2026-12-01', '2026-09-01', '2026-01-01']);
});

test('要約がある記事だけ、要約と作成者・作成日を返す', () => {
    assert.deepEqual(組み立てる(記事一覧, 'implementation-hyperstrata', []).record, {
        summary: '地層のメタファーを素直に実装した考えを述べた記事の要約。',
        annotator: 'claude-sonnet-5',
        annotatedAt: '2026-09-10T13:00:00Z'
    });
    assert.equal(組み立てる(記事一覧, 'hyperstrata', []).record, null);
});

test('説明が無い関係(限定記事の注釈)も行として出し、一覧に無い関係先は無視する', () => {
    const posts = 記事一覧.map(post => (post.slug === 'implementation-hyperstrata'
        ? {...post, inferredRefs: [{slug: 'hyperstrata', type: 'continues', reason: null}, {slug: 'missing', type: 'continues', reason: null}]}
        : {...post, refs: [], inferredRefs: []}));
    const view = 組み立てる(posts, 'implementation-hyperstrata', []);
    assert.deepEqual(view.rows.map(row => [row.slug, row.reason]), [['hyperstrata', null]]);
});

test('posts が配列でない場合は例外を投げる', () => {
    assert.throws(() => 組み立てる(null, 'a', []), /posts/);
});
