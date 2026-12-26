/**
 * 記事一覧(partials/post-list.hbs と assets/js/post-list.js)と、デザイントークンのテスト。
 *
 * JS は gulp で連結するブラウザ向けのため node:vm で読み込み、window.PostList に公開した純粋関数を検証する。
 * パーシャルは素の Handlebars で描画し、JavaScript 無しでも一覧として成立することを確かめる。
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import Handlebars from 'handlebars';

const 読む = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const 素の値 = value => JSON.parse(JSON.stringify(value));

function 関数群() {
    const context = {window: {}};
    vm.runInNewContext(読む('../assets/js/post-list.js'), context);
    return context.window.PostList;
}

const 引用グラフ = [
    {slug: '続報', publishedAt: '2026-09-10T00:00:00Z', refs: ['最初の猟'], inferredRefs: [{slug: '最初の猟'}, {slug: '猫の話'}]},
    {slug: '別の続報', publishedAt: '2026-12-01T00:00:00Z', refs: [], inferredRefs: [{slug: '最初の猟'}]},
    {slug: '最初の猟', publishedAt: '2026-02-28T00:00:00Z', refs: [], inferredRefs: []}
];

test('後の記事からの読みを新しい順に並べ、本人の引用と機械の推定を区別する', () => {
    const readings = 関数群().collectReadings(引用グラフ);
    assert.deepEqual(素の値(readings['最初の猟'].map(r => [r.post.slug, r.human])), [['別の続報', false], ['続報', true]]);
});

test('同じ記事からの引用と推定が重なるときは、本人の引用だけを残す', () => {
    const readings = 関数群().collectReadings(引用グラフ);
    assert.equal(readings['最初の猟'].filter(r => r.post.slug === '続報').length, 1);
    assert.equal(readings['続報'], undefined);
});

test('公開年は日本時間で決め、解釈できない日時は null にする', () => {
    const {yearOf} = 関数群();
    // UTC では 2025-12-31、日本時間では 2026-01-01
    assert.equal(yearOf('2025-12-31T16:00:00.000Z'), 2026);
    assert.equal(yearOf('日付ではない'), null);
});

test('JavaScript 無しでも、各記事が日付とリンクつきで出る', () => {
    const hbs = Handlebars.create();
    hbs.registerHelper('foreach', (items, options) => items.map((item, index) => options.fn(item, {data: {first: index === 0}})).join(''));
    hbs.registerHelper('t', text => text);
    hbs.registerHelper('asset', path => '/assets/' + path);
    hbs.registerHelper('page_url', () => '/page/2/');
    hbs.registerHelper('img_url', url => url);
    hbs.registerHelper('has', () => '');
    hbs.registerHelper('date', (value, options) => ({'YYYY年M月D日': '2026年12月20日', YYYY年: '2026年'})[options.hash.format] || value);
    hbs.registerPartial('icons/lock', '');
    const html = hbs.compile(読む('../partials/post-list.hbs'))({
        posts: [{slug: '20261220-getting-cold', title: '寒くなってきた', url: '/20261220-getting-cold/', custom_excerpt: '猫が布団で寝る', published_at: '2026-12-20T13:23:05.000Z', access: true}],
        pagination: {next: 2}
    });
    assert.match(html, /<a[^>]+href="\/20261220-getting-cold\/"/);
    assert.match(html, /2026年12月20日/);
    assert.match(html, /class="gh-list-year">2026年</, '先頭の年は、表示後に行がずれないよう最初から出す');
    assert.match(html, /href="\/page\/2\/"/);
    assert.doesNotMatch(html, /<img/, '画像の無い記事に空の画像を出さない');
});

test('色と書体の直書きはトークン定義(tokens.css)だけに置く', () => {
    const css = 読む('../assets/css/site.css').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.deepEqual(css.match(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(/gi), null);
    assert.equal(css.match(/font-family:(?!\s*(?:var\(|inherit))/g), null);
});

function 輝度(hex) {
    const [r, g, b] = hex.match(/[0-9a-f]{2}/gi).map(x => parseInt(x, 16) / 255).map(x => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

test('本文は 7 以上、補足は 4.5 以上のコントラストが、どちらの地の上でもある', () => {
    const css = 読む('../assets/css/tokens.css');
    const 色 = name => css.match(new RegExp(`--${name}: (#[0-9a-f]{6});`))[1];
    const 比 = (x, y) => (Math.max(輝度(x), 輝度(y)) + 0.05) / (Math.min(輝度(x), 輝度(y)) + 0.05);
    for (const ground of ['ground', 'ground-quiet']) {
        assert.ok(比(色('ink'), 色(ground)) >= 7, `本文 / ${ground}`);
        assert.ok(比(色('quiet'), 色(ground)) >= 4.5, `補足 / ${ground}`);
    }
});
