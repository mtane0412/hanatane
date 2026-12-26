/**
 * 時間の柱(partials/time-column.hbs と assets/js/time-column.js)のテスト。
 *
 * JS は gulp で連結するブラウザ向けのため node:vm で読み込み、window.TimeColumn に公開した純粋関数を検証する。
 * パーシャルは素の Handlebars で描画し、JavaScript 無しでも一覧として成立することを確かめる。
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
import vm from 'node:vm';
import Handlebars from 'handlebars';

const 読む = path => readFileSync(new URL(path, import.meta.url), 'utf8');

function 関数群() {
    const context = {window: {}};
    vm.runInNewContext(読む('../assets/js/time-column.js'), context);
    return context.window.TimeColumn;
}

const 引用グラフ = [
    {slug: '続報', refs: ['最初の猟'], inferredRefs: [{slug: '最初の猟'}, {slug: '猫の話'}]},
    {slug: '別の続報', refs: [], inferredRefs: [{slug: '最初の猟'}]},
    {slug: '最初の猟', refs: [], inferredRefs: []}
];

test('空いた日数が長いほど層が厚くなり、上限で止まる', () => {
    const {bedGap} = 関数群();
    assert.equal(bedGap(0), 0);
    assert.ok(bedGap(30) > bedGap(3));
    assert.equal(bedGap(400), bedGap(4000));
});

test('同じ記事からの引用と推定は 1 回の読みとして数える', () => {
    const {countReadings} = 関数群();
    const counts = countReadings(引用グラフ);
    assert.equal(counts['最初の猟'], 2);
    assert.equal(counts['猫の話'], 1);
    assert.equal(counts['続報'], undefined);
});

test('本人の引用と機械の推定を区別し、同じ相手は本人の引用だけを残す', () => {
    const {collectEdges} = 関数群();
    const edges = JSON.parse(JSON.stringify(collectEdges(引用グラフ)));
    assert.deepEqual(edges, [
        {from: '続報', to: '最初の猟', human: true},
        {from: '続報', to: '猫の話', human: false},
        {from: '別の続報', to: '最初の猟', human: false}
    ]);
});

test('弧は光の線から出て戻り、左の余白をはみ出さない', () => {
    const {arcPath} = 関数群();
    const xs = arcPath(40, 100, 9000).match(/-?[\d.]+/g).map(Number).filter((_, i) => i % 2 === 0);
    assert.equal(xs[0], 40);
    assert.equal(xs.at(-1), 40);
    assert.ok(Math.min(...xs) >= 0);
});

test('公開日時は日本時間の年と月として深さに変換する', () => {
    const {depthOf} = 関数群();
    // UTC では 2025-12-31、日本時間では 2026-01-01
    assert.deepEqual(JSON.parse(JSON.stringify(depthOf('2025-12-31T16:00:00.000Z'))), {year: 2026, month: 1});
    assert.equal(depthOf('日付ではない'), null);
});

test('JavaScript 無しでも、各記事が年月つきの層とリンクで出る', () => {
    const hbs = Handlebars.create();
    hbs.registerHelper('foreach', (items, options) => items.map(item => options.fn(item)).join(''));
    hbs.registerHelper('t', text => text);
    hbs.registerHelper('asset', path => '/assets/' + path);
    hbs.registerHelper('page_url', () => '/page/2/');
    hbs.registerHelper('has', () => '');
    hbs.registerHelper('date', (value, options) => ({YYYY: '2026', M: '12', 'YYYY年M月D日': '2026年12月20日'})[options.hash.format] || value);
    hbs.registerPartial('icons/lock', '');
    const html = hbs.compile(読む('../partials/time-column.hbs'))({
        posts: [{slug: '20261220-getting-cold', title: '寒くなってきた', url: '/20261220-getting-cold/', custom_excerpt: '猫が布団で寝る', published_at: '2026-12-20T13:23:05.000Z', access: true}],
        pagination: {next: 2}
    });
    assert.match(html, /--y:\s*2026;\s*--m:\s*12/);
    assert.match(html, /<a[^>]+href="\/20261220-getting-cold\/"/);
    assert.match(html, /2026年12月20日/);
    assert.match(html, /href="\/page\/2\/"/);
});

test('色の直書きはトークン定義(tokens.css)だけに置く', () => {
    const css = 読む('../assets/css/time-column.css').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.deepEqual(css.match(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch)\([^v]/gi), null);
    assert.equal(css.match(/font-family:(?!\s*(?:var\(|inherit))/g), null);
    assert.ok(existsSync(new URL('../assets/css/tokens.css', import.meta.url)));
});

/** tokens.css の係数から、公開後 age か月の背景と文字の色(OKLCH)を CSS と同じ式で求める */
function 層の色(age, grain = 0) {
    const css = 読む('../assets/css/tokens.css');
    const v = name => Number(css.match(new RegExp(`--${name}:\\s*(-?[\\d.]+);`))[1]);
    const rock = age >= v('rock-age') ? 1 : 0;
    const soft = Math.min(age, v('rock-age'));
    const deep = Math.max(0, Math.min(age, v('floor-age')) - v('rock-age'));
    return {
        bed: [grain * v('grain-l') + v('air-l') - v('settle-l') * soft - v('rock-l') * rock - v('sink-l') * deep, v('air-c') + v('settle-c') * soft, v('air-h') - v('settle-h') * soft + v('rock-h') * rock + v('sink-h') * deep],
        ink: [v('ink-l') + v('ink-rock-l') * rock, v('ink-c'), v('ink-h')],
        lamp: css.match(rock ? /--lamp-rock: oklch\(([^)]+)\)/ : /--link-soft: oklch\(([^)]+)\)/)[1].split(' ').map(Number),
        quiet: [v('quiet-l') + v('quiet-rock-l') * rock, v('ink-c'), v('ink-h')]
    };
}

/** OKLCH の相対輝度(sRGB の範囲に切り詰める) */
function 輝度([L, C, H]) {
    const a = C * Math.cos(H * Math.PI / 180), b = C * Math.sin(H * Math.PI / 180);
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const [r, g, bl] = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s].map(x => Math.min(1, Math.max(0, x)));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
}

const コントラスト = (x, y) => {
    const [hi, lo] = [輝度(x), 輝度(y)].sort((p, q) => q - p);
    return (hi + 0.05) / (lo + 0.05);
};

test('どの深さの層でも、本文は 7 以上・補足とリンクは 4.5 以上のコントラストがある', () => {
    for (let step = 0; step <= 240; step += 1) {
        const age = Math.floor(step / 2);
        const {bed, ink, quiet, lamp} = 層の色(age, step % 2);
        assert.ok(コントラスト(ink, bed) >= 7, `本文 ${age} か月: ${コントラスト(ink, bed).toFixed(2)}`);
        assert.ok(コントラスト(quiet, bed) >= 4.5, `補足 ${age} か月: ${コントラスト(quiet, bed).toFixed(2)}`);
        assert.ok(コントラスト(lamp, bed) >= 4.5, `リンク ${age} か月: ${コントラスト(lamp, bed).toFixed(2)}`);
    }
});
