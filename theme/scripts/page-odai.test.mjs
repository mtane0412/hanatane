/**
 * page-odai.hbs(slug が odai の固定ページ「お題箱」)のテスト。
 *
 * Ghost 本体のヘルパー群は使えないため、素の Handlebars で描画し、
 * テンプレートが利用する Ghost のヘルパーとパーシャルをスタブとして登録する
 * (scripts/head-title.test.mjs と同じ方式)。
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import Handlebars from 'handlebars';

// 先頭の `{{!< default}}` は Ghost のレイアウト指定で、素の Handlebars ではコメントとして無視される
const template = readFileSync(new URL('../page-odai.hbs', import.meta.url), 'utf8');
const translations = JSON.parse(readFileSync(new URL('../locales-local/ja.json', import.meta.url), 'utf8'));

/**
 * テンプレートをお題箱ページのコンテキストで描画する。
 *
 * @param {boolean} canComment - Ghost がページに付ける `comments`(閲覧権限があり、コメントが有効なら true)
 * @returns {string} 描画結果
 */
function render(canComment) {
    const hbs = Handlebars.create();
    hbs.registerPartial('feature-image', '');
    hbs.registerHelper('match', function (value, options) {
        return value ? options.fn(this) : options.inverse(this);
    });
    hbs.registerHelper('t', key => translations[key]);
    hbs.registerHelper('post_class', () => 'post page');
    hbs.registerHelper('content', () => new Handlebars.SafeString('<p>聞いてみたい話を書いてください。</p>'));
    // `comments` は値(`{{#if comments}}`)とヘルパー(`{{comments title="…"}}`)の両方で使われる。
    // 素の Handlebars では同名のヘルパーが値より優先されるため、出力側だけ別名に置き換える
    const source = template.replace('{{comments ', '{{comments_output ');
    hbs.registerHelper('comments_output', options => new Handlebars.SafeString(
        `<script data-ghost-comments data-title="${options.hash.title}"></script>`
    ));
    return hbs.compile(source)(
        {post: {title: 'お題箱', comments: canComment}},
        {data: {page: {show_title_and_feature_image: true}}}
    );
}

test('お題箱を読めるメンバーには、本文の下にコメント欄を出す', () => {
    const html = render(true);
    assert.ok(html.includes('お題箱</h1>'), html);
    assert.ok(html.includes('data-title="お題"'), html);
    assert.ok(html.includes('聞いてみたい話'), html);
    assert.ok(html.indexOf('data-ghost-comments') > html.indexOf('聞いてみたい話'), html);
});

test('お題箱を読めない人には、コメント欄の枠も出さない', () => {
    const html = render(false);
    assert.ok(!html.includes('gh-comments'), html);
    assert.ok(!html.includes('data-ghost-comments'), html);
});
